// satacc: saturating accumulator. Reference model (behavioural). Specification: ../spec.md.
module satacc (
    input  wire               clk,
    input  wire               rst,
    input  wire               clr,
    input  wire               en,
    input  wire signed [7:0]  x,
    output reg  signed [11:0] acc,
    output reg                ovf
);
    // The sum with one guard bit: a 12-bit value plus an 8-bit value fits in 13 bits.
    wire signed [12:0] sum = acc + x;
    // The sum is out of range when it is outside -2047..+2047.
    wire over  = sum >  13'sd2047;
    wire under = sum < -13'sd2047;

    always @(posedge clk) begin
        if (rst || clr) begin
            acc <= 12'sd0;
            ovf <= 1'b0;
        end else if (en) begin
            if (over || under) begin
                // Saturate to the bound on the side of the sum.
                acc <= over ? 12'sd2047 : -12'sd2047;
                ovf <= 1'b1;
            end else begin
                acc <= sum[11:0];
            end
        end
    end
endmodule
